import { v4 as uuidv4 } from 'uuid';
import pg from 'pg';
import bcrypt from 'bcryptjs';
import { validateSchoolGroup } from '../validators/schoolGroup.js';
import prisma from '../lib/prisma.js';

const { Client } = pg;

/**
 * Onboard a new school group and create its database
 */
export const onboardSchoolGroup = async (req, res) => {
  try {
    const data = req.body;
    
    console.log('Prisma client:', prisma);
    console.log('Prisma schoolGroup:', prisma?.schoolGroup);
    
    // Check if subdomain already exists
    const existingGroup = await prisma.schoolGroup.findUnique({
      where: { subdomain: data.subdomain }
    });
    
    if (existingGroup) {
      return res.status(400).json({
        success: false,
        message: `Subdomain "${data.subdomain}" already exists`,
      });
    }
    
    // Check if contact email already exists in ANY group database
    // (GroupAdmins are now stored in group databases, not admin DB)
    const existingGroups = await prisma.schoolGroup.findMany({
      where: { status: { in: ['Active', 'active'] } },
      select: {
        id: true,
        dbName: true,
        dbHost: true,
        dbUser: true,
        dbPassword: true,
      }
    });

    // Check each group's database for the email
    for (const group of existingGroups) {
      try {
        const dbHost = group.dbHost || process.env.DB_SCHOOLS_HOST || 'localhost';
        const dbPort = parseInt(process.env.DB_SCHOOLS_PORT || 5433);

        const checkClient = new Client({
          host: dbHost,
          port: dbPort,
          user: group.dbUser || process.env.DB_SCHOOLS_USER || 'school_admin',
          password: group.dbPassword || process.env.DB_SCHOOLS_PASSWORD || 'school123',
          database: group.dbName,
        });

        await checkClient.connect();

        // Check if email exists in this group's database
        const emailCheck = await checkClient.query(
          `SELECT id FROM group_admins WHERE email = $1`,
          [data.contactEmail]
        );

        await checkClient.end();

        if (emailCheck.rows.length > 0) {
          return res.status(400).json({
            success: false,
            message: `Email "${data.contactEmail}" is already registered in another group`,
          });
        }
      } catch (error) {
        // If database doesn't exist or tables aren't created yet, skip it
        console.warn(`Warning: Could not check email in group ${group.id}:`, error.message);
        continue;
      }
    }
    
    // Generate UUID for the group
    const groupUuid = uuidv4();
    
    // Generate database name using UUID (replace hyphens with underscores)
    const dbName = `campusgrid_group_${groupUuid.replace(/-/g, '_')}`;
    const dbPassword = generatePassword();
    
    // Generate admin password
    const adminPassword = generateAdminPassword();
    const hashedPassword = await bcrypt.hash(adminPassword, 10);
    
    // Create database for the school group
    await createSchoolDatabase(dbName);
    
    // Convert string numbers to integers
    const groupData = {
      ...data,
      establishedYear: parseInt(data.establishedYear),
      noOfSchools: data.noOfSchools ? parseInt(data.noOfSchools) : null,
    };
    
    // Create school group record in admin database (metadata only)
    const schoolGroup = await prisma.schoolGroup.create({
      data: {
        id: groupUuid,
        ...groupData,
        dbName,
        dbHost: process.env.DB_SCHOOLS_HOST || 'localhost',
        dbUser: process.env.DB_SCHOOLS_USER || 'school_admin',
        dbPassword,
      }
    });
    
    // Create admin user for the group IN THE GROUP DATABASE (not admin DB)
    const groupDbClient = new Client({
      host: process.env.DB_SCHOOLS_HOST || 'localhost',
      port: process.env.DB_SCHOOLS_PORT || 5433,
      user: process.env.DB_SCHOOLS_USER || 'school_admin',
      password: process.env.DB_SCHOOLS_PASSWORD || 'school123',
      database: dbName,
    });
    
    await groupDbClient.connect();
    
    // Insert GroupAdmin into group database
    const adminResult = await groupDbClient.query(
      `INSERT INTO group_admins (email, password, name, role, is_active, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, NOW(), NOW())
       RETURNING id, email, name, role, created_at`,
      [
        data.contactEmail,
        hashedPassword,
        data.contactPerson,
        'admin',
        true
      ]
    );
    
    const admin = adminResult.rows[0];
    await groupDbClient.end();
    
    res.status(201).json({
      success: true,
      message: 'School group onboarded successfully',
      data: {
        id: schoolGroup.id,
        groupName: schoolGroup.groupName,
        displayName: schoolGroup.displayName,
        subdomain: schoolGroup.subdomain,
        dbName: schoolGroup.dbName,
        status: schoolGroup.status,
        admin: {
          email: admin.email,
          password: adminPassword, // Only return in response, not stored in plain text
          name: admin.name,
        },
        connectionString: `postgresql://${schoolGroup.dbUser}:${schoolGroup.dbPassword}@${schoolGroup.dbHost}:${process.env.DB_SCHOOLS_PORT || 5433}/${schoolGroup.dbName}`,
        createdAt: schoolGroup.createdAt,
      }
    });
    
  } catch (error) {
    console.error('Error onboarding school group:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to onboard school group',
      error: error.message,
    });
  }
};

/**
 * Get all school groups
 */
export const getAllSchoolGroups = async (req, res) => {
  try {
    const { page = 1, limit = 20, status, search } = req.query;
    
    const where = {};
    if (status) where.status = status;
    if (search) {
      where.OR = [
        { groupName: { contains: search, mode: 'insensitive' } },
        { displayName: { contains: search, mode: 'insensitive' } },
        { contactEmail: { contains: search, mode: 'insensitive' } },
      ];
    }
    
    const [groups, total] = await Promise.all([
      prisma.schoolGroup.findMany({
        where,
        skip: (page - 1) * limit,
        take: parseInt(limit),
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          groupName: true,
          displayName: true,
          organizationType: true,
          subdomain: true,
          contactEmail: true,
          contactPhone: true,
          state: true,
          city: true,
          status: true,
          planType: true,
          createdAt: true,
          updatedAt: true,
        }
      }),
      prisma.schoolGroup.count({ where })
    ]);
    
    res.json({
      success: true,
      data: groups,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total,
        totalPages: Math.ceil(total / limit),
      }
    });
    
  } catch (error) {
    console.error('Error fetching school groups:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch school groups',
      error: error.message,
    });
  }
};

/**
 * Get a specific school group by ID
 */
export const getSchoolGroupById = async (req, res) => {
  try {
    const { id } = req.params;
    
    const group = await prisma.schoolGroup.findUnique({
      where: { id }
    });
    
    if (!group) {
      return res.status(404).json({
        success: false,
        message: 'School group not found',
      });
    }
    
    // Don't expose sensitive data
    const { dbPassword, ...groupData } = group;
    
    res.json({
      success: true,
      data: groupData,
    });
    
  } catch (error) {
    console.error('Error fetching school group:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch school group',
      error: error.message,
    });
  }
};

/**
 * Update a school group
 */
export const updateSchoolGroup = async (req, res) => {
  try {
    const { id } = req.params;
    const updateData = req.body;
    
    // Check if group exists
    const existingGroup = await prisma.schoolGroup.findUnique({
      where: { id }
    });
    
    if (!existingGroup) {
      return res.status(404).json({
        success: false,
        message: 'School group not found',
      });
    }
    
    // Update the group
    const updatedGroup = await prisma.schoolGroup.update({
      where: { id },
      data: updateData
    });
    
    // Don't expose sensitive data
    const { dbPassword, ...groupData } = updatedGroup;
    
    res.json({
      success: true,
      message: 'School group updated successfully',
      data: groupData,
    });
    
  } catch (error) {
    console.error('Error updating school group:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to update school group',
      error: error.message,
    });
  }
};

/**
 * Create a new PostgreSQL database for a school group
 */
async function createSchoolDatabase(dbName, dbPassword) {
  const client = new Client({
    host: process.env.DB_SCHOOLS_HOST || 'localhost',
    port: process.env.DB_SCHOOLS_PORT || 5433,
    user: process.env.DB_SCHOOLS_USER || 'school_admin',
    password: process.env.DB_SCHOOLS_PASSWORD || 'school123',
    database: 'postgres', // Connect to default postgres database
  });
  
  try {
    await client.connect();
    
    // Create database
    await client.query(`CREATE DATABASE ${dbName};`);
    
    // Connect to the new database
    const dbClient = new Client({
      host: process.env.DB_SCHOOLS_HOST || 'localhost',
      port: process.env.DB_SCHOOLS_PORT || 5433,
      user: process.env.DB_SCHOOLS_USER || 'school_admin',
      password: process.env.DB_SCHOOLS_PASSWORD || 'school123',
      database: dbName,
    });
    
    await dbClient.connect();
    
    // Create extensions
    await dbClient.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp";`);
    
    // ========================================
    // CREATE ALL USER TABLES IN GROUP DATABASE
    // ========================================
    
    // 1. GROUP ADMINS TABLE
    await dbClient.query(`
      CREATE TABLE IF NOT EXISTS group_admins (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        email VARCHAR(255) UNIQUE NOT NULL,
        password VARCHAR(255) NOT NULL,
        name VARCHAR(255) NOT NULL,
        role VARCHAR(50) DEFAULT 'admin',
        is_active BOOLEAN DEFAULT true,
        last_login TIMESTAMP,
        reset_token VARCHAR(255),
        reset_token_expiry TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // 2. SCHOOLS TABLE
    await dbClient.query(`
      CREATE TABLE IF NOT EXISTS schools (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        
        -- Basic Information
        school_name VARCHAR(255) NOT NULL,
        school_code VARCHAR(255) UNIQUE NOT NULL,
        school_type VARCHAR(100),
        education_board VARCHAR(100),
        academic_level TEXT[],
        description TEXT,
        logo_url VARCHAR(500),
        
        -- Address
        address_line1 VARCHAR(500) NOT NULL,
        address_line2 VARCHAR(500),
        city VARCHAR(100) NOT NULL,
        district VARCHAR(100),
        state VARCHAR(100) NOT NULL,
        country VARCHAR(100) DEFAULT 'India',
        pincode VARCHAR(20) NOT NULL,
        
        -- Primary Contact
        primary_contact_name VARCHAR(255) NOT NULL,
        primary_contact_role VARCHAR(100),
        primary_contact_email VARCHAR(255) NOT NULL,
        primary_contact_phone VARCHAR(50) NOT NULL,
        alternate_contact_name VARCHAR(255),
        alternate_contact_email VARCHAR(255),
        alternate_phone VARCHAR(50),
        
        -- Academic Configuration
        academic_year_start TIMESTAMP,
        academic_year_end TIMESTAMP,
        grades_offered TEXT[],
        sections_per_grade TEXT[],
        grading_system VARCHAR(100),
        attendance_type VARCHAR(100),
        subjects_offered TEXT[],
        
        -- Finance
        fee_structure_type VARCHAR(100),
        billing_contact_email VARCHAR(255),
        payment_modes TEXT[],
        bank_name VARCHAR(255),
        account_number VARCHAR(100),
        ifsc_code VARCHAR(50),
        tax_id VARCHAR(100),
        
        -- Status
        status VARCHAR(50) DEFAULT 'Active',
        
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // 3. SCHOOL ADMINS TABLE
    await dbClient.query(`
      CREATE TABLE IF NOT EXISTS school_admins (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        email VARCHAR(255) UNIQUE NOT NULL,
        password VARCHAR(255) NOT NULL,
        name VARCHAR(255) NOT NULL,
        role VARCHAR(50) DEFAULT 'admin',
        school_id UUID NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
        is_active BOOLEAN DEFAULT true,
        must_change_password BOOLEAN DEFAULT true,
        last_login TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // 4. TEACHERS TABLE
    await dbClient.query(`
      CREATE TABLE IF NOT EXISTS teachers (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        
        -- Basic Info
        first_name VARCHAR(255) NOT NULL,
        last_name VARCHAR(255) NOT NULL,
        email VARCHAR(255) UNIQUE NOT NULL,
        phone VARCHAR(50) NOT NULL,
        date_of_birth TIMESTAMP,
        gender VARCHAR(20),
        qualification VARCHAR(255),
        specialization VARCHAR(255),
        experience INTEGER,
        employee_id VARCHAR(255) UNIQUE NOT NULL,
        joining_date TIMESTAMP,
        
        -- Address
        address VARCHAR(500),
        city VARCHAR(100),
        state VARCHAR(100),
        pincode VARCHAR(20),
        
        -- Subjects
        subjects TEXT[],
        
        -- School Relation
        school_id UUID NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
        
        -- Status
        status VARCHAR(50) DEFAULT 'Active',
        
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // 5. CLASSES TABLE
    await dbClient.query(`
      CREATE TABLE IF NOT EXISTS classes (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        
        -- Class Info
        grade VARCHAR(50) NOT NULL,
        section VARCHAR(50) NOT NULL,
        academic_year VARCHAR(50) NOT NULL,
        room VARCHAR(50),
        
        -- Teacher Relation
        class_teacher_id UUID REFERENCES teachers(id),
        
        -- School Relation
        school_id UUID NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
        
        -- Status
        status VARCHAR(50) DEFAULT 'Active',
        
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        
        UNIQUE(school_id, grade, section, academic_year)
      );
    `);

    // 6. STUDENTS TABLE
    await dbClient.query(`
      CREATE TABLE IF NOT EXISTS students (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        
        -- Basic Info
        first_name VARCHAR(255) NOT NULL,
        last_name VARCHAR(255) NOT NULL,
        email VARCHAR(255),
        phone VARCHAR(50),
        date_of_birth TIMESTAMP,
        gender VARCHAR(20),
        blood_group VARCHAR(10),
        admission_number VARCHAR(255) UNIQUE NOT NULL,
        admission_date TIMESTAMP,
        
        -- Parent/Guardian Info
        father_name VARCHAR(255),
        mother_name VARCHAR(255),
        guardian_phone VARCHAR(50),
        guardian_email VARCHAR(255),
        
        -- Address
        address VARCHAR(500),
        city VARCHAR(100),
        state VARCHAR(100),
        pincode VARCHAR(20),
        
        -- Academic
        current_grade VARCHAR(50),
        section VARCHAR(50),
        roll_number VARCHAR(50),
        
        -- School Relation
        school_id UUID NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
        
        -- Class Relation
        class_id UUID REFERENCES classes(id),
        
        -- Status
        status VARCHAR(50) DEFAULT 'Active',
        
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);
    
        // 7. USER_SCHOOLS TABLE (Many-to-Many relationship)
        await dbClient.query(`
          CREATE TABLE IF NOT EXISTS user_schools (
            id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
            user_id UUID NOT NULL,
            user_type VARCHAR(50) NOT NULL DEFAULT 'school_admin',
            school_id UUID NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
            role VARCHAR(50) DEFAULT 'admin',
            is_primary BOOLEAN DEFAULT false,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            
            UNIQUE(user_id, user_type, school_id)
          );
        `);

        // Create indexes for performance
        await dbClient.query(`
          -- Group Admins indexes
          CREATE INDEX IF NOT EXISTS idx_group_admins_email ON group_admins(email);
          
          -- Schools indexes
          CREATE INDEX IF NOT EXISTS idx_schools_school_code ON schools(school_code);
          CREATE INDEX IF NOT EXISTS idx_schools_status ON schools(status);
          
          -- School Admins indexes
          CREATE INDEX IF NOT EXISTS idx_school_admins_email ON school_admins(email);
          CREATE INDEX IF NOT EXISTS idx_school_admins_school_id ON school_admins(school_id);
          
          -- User Schools indexes
          CREATE INDEX IF NOT EXISTS idx_user_schools_user_id ON user_schools(user_id, user_type);
          CREATE INDEX IF NOT EXISTS idx_user_schools_school_id ON user_schools(school_id);
          CREATE INDEX IF NOT EXISTS idx_user_schools_primary ON user_schools(user_id, user_type, is_primary) WHERE is_primary = true;
          
          -- Teachers indexes
          CREATE INDEX IF NOT EXISTS idx_teachers_email ON teachers(email);
          CREATE INDEX IF NOT EXISTS idx_teachers_employee_id ON teachers(employee_id);
          CREATE INDEX IF NOT EXISTS idx_teachers_school_id ON teachers(school_id);
          
          -- Classes indexes
          CREATE INDEX IF NOT EXISTS idx_classes_school_id ON classes(school_id);
          
          -- Students indexes
          CREATE INDEX IF NOT EXISTS idx_students_school_id ON students(school_id);
          CREATE INDEX IF NOT EXISTS idx_students_class_id ON students(class_id);
          CREATE INDEX IF NOT EXISTS idx_students_admission_number ON students(admission_number);
        `);
    
    // Grant permissions
    await dbClient.query(`GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO ${process.env.DB_SCHOOLS_USER || 'school_admin'};`);
    await dbClient.query(`GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO ${process.env.DB_SCHOOLS_USER || 'school_admin'};`);
    
    await dbClient.end();
    await client.end();
    
    console.log(`✅ Database ${dbName} created successfully`);
    
  } catch (error) {
    await client.end();
    console.error(`❌ Error creating database ${dbName}:`, error.message);
    throw error;
  }
}

/**
 * Generate a secure random password for database
 */
function generatePassword() {
  return `CG${uuidv4().replace(/-/g, '').substring(0, 14)}!`;
}

/**
 * Generate a secure random password for admin users
 */
function generateAdminPassword() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%';
  let password = '';
  for (let i = 0; i < 12; i++) {
    password += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return password;
}
